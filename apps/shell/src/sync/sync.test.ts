import { SyncHost, type SyncPlatform } from "./host.ts"
import { type Page, type PageMessage, UiHost } from "@bark/engine"
import {
	BrowserState,
	Channel,
	DEFAULT_PROFILE_ID,
	DEFAULT_THEME,
	FolderId,
	ProfileId,
	type SyncRequest,
	ThemeId,
} from "@bark/protocol"
import { Deferred, Effect, Layer, Schema, Redacted } from "effect"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { Browser } from "../browser.ts"
import { memoryEngine } from "../engine/portable/memory.ts"
import { portablePlatform } from "../engine/portable/platform.ts"
import { events } from "../engine/portable/transport.ts"
import { developmentBrowser } from "../runtime.ts"
import { savedLayout, savedTabs, savedThemes } from "../saved.ts"
import { EventJournal } from "effect/eventlog"
import { type Item, validate, validateMutation } from "./items.ts"
import { type Replica, reconcile, type Entries, type Checkpoint } from "./journal.ts"
import { configured, connect, resume } from "./vault.ts"

const password = "a temporary sync passphrase"
const roots: Array<string> = []
afterEach(() => {
	for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true })
})
const fixture = () => {
	const base = mkdtempSync(join(tmpdir(), "bark-sync-"))
	roots.push(base)
	const a = join(base, "a")
	const b = join(base, "b")
	const parent = join(base, "shared")
	const vault = join(parent, "Bark Sync")
	for (const path of [a, b, parent]) mkdirSync(path)
	for (const path of [a, b]) writeFileSync(join(path, "intro.json"), JSON.stringify({ played: true }))
	const secrets = new Map<string, string>()
	const host: SyncPlatform = {
		choose: async () => parent,
		protect: async (text) => {
			const token = randomBytes(32)
			secrets.set(token.toString("hex"), text)
			return token
		},
		unlock: async (token) => secrets.get(token.toString("hex")) ?? "",
	}
	return { a, b, parent, vault, host }
}

const profile = DEFAULT_PROFILE_ID
const pin = (url: string): Item => ({ _tag: "Pin", profile, id: randomUUID(), url, name: null })

const testReplica = (previous: Checkpoint | null = null, remote: Entries = []): Replica => ({
	identity: { publicKey: randomUUID(), privateKey: Redacted.make(Uint8Array.from(randomBytes(32))) },
	previous,
	remote,
})
const project = (replica: Replica, local: ReadonlyArray<Item> = []) =>
	Effect.runPromise(reconcile(replica, local))

describe("Effect event journal", () => {
	it("converges across concurrent edits, deletes, stale files, and duplicate URLs", async () => {
		const url = "https://example.test/"
		const first = pin(url)
		const second = pin(url)
		const applied: Array<Item> = [first, second, { _tag: "ConfirmQuit", confirm: true }]
		const original = await project(testReplica(), applied)
		const checkpoint = { applied, entries: original.entries }
		const left = await project(testReplica(checkpoint), [second, { _tag: "ConfirmQuit", confirm: false }])
		const right = await project(testReplica(checkpoint), [...applied, pin(url)])
		const merged = await project(testReplica(null, [...left.entries, ...right.entries]))
		const replayed = await project(
			testReplica(null, [...right.entries, ...original.entries, ...left.entries, ...merged.entries]),
		)
		expect(replayed.entries).toEqual(merged.entries)
		expect(merged.changes.filter((change) => change.value?._tag === "Pin")).toHaveLength(2)
		expect(merged.changes.find((change) => change.key === "confirmQuit")?.value).toEqual({
			_tag: "ConfirmQuit",
			confirm: false,
		})
		expect((await project(testReplica(checkpoint, merged.entries), applied)).entries).toEqual(
			merged.entries,
		)
	})
	it("ignores an older remote rename while retaining its independent move", async () => {
		const id = FolderId.make("folder")
		const folder = { _tag: "Folder" as const, profile, id, name: "Work", collapsed: false }
		const position = { _tag: "Position" as const, profile, id, parent: null, at: 0 }
		const applied = [folder, position]
		const { entries } = await project(testReplica(), applied)
		const first = await project(testReplica({ entries, applied }), [
			{ ...folder, name: "One" },
			{ ...position, at: 3 },
		])
		const edited = [{ ...folder, name: "Two" }, position]
		const second = await project(testReplica({ entries, applied }), edited)
		const merged = await project(
			testReplica({ entries: second.entries, applied: edited }, first.entries),
			edited,
		)
		expect(merged.changes.map((entry) => entry.value)).toEqual([
			{ ...folder, name: "Two" },
			{ ...position, at: 3 },
		])
		expect(merged.entries.map((entry) => entry.idString)).toEqual([
			first.entries.find((entry) => entry.primaryKey.startsWith("position/"))?.idString,
			second.entries.find((entry) => entry.primaryKey.startsWith("folder/"))?.idString,
		])
	})
	it("rejects altered keys, unknown event tags and reused IDs before replay", async () => {
		const { entries } = await project(testReplica(), [
			pin("https://a.example/"),
			pin("https://b.example/"),
		])
		const [a, b] = entries
		if (!a || !b) throw new Error("Missing test entries")
		const payload = Buffer.from(a.payload)
		const offset = payload.indexOf("https://")
		expect(offset).toBeGreaterThanOrEqual(0)
		payload.write("file:///", offset)
		await expect(
			project(testReplica(null, [new EventJournal.Entry({ ...a, payload })])),
		).rejects.toThrow()
		for (const bad of [
			new EventJournal.Entry({ ...a, event: "InstallMod" }),
			new EventJournal.Entry({ ...a, primaryKey: b.primaryKey }),
			new EventJournal.Entry({ ...b, id: a.id }),
		]) {
			await expect(project(testReplica(null, [a, bad]))).rejects.toThrow()
		}
	})
	it("rejects unsafe data even from an authenticated writer", () => {
		for (const url of [
			"https://a:b@example.com",
			"https://example.com/?access_token=123",
			"file:///tmp/secret",
			"javascript:alert(1)",
			"bark://settings",
		])
			expect(() => validate([pin(url)])).toThrow()
		for (const key of [
			"profile/default",
			"profile/private-1234",
			"folder/other/test",
			"pin/default/bad",
			"theme/" + DEFAULT_THEME.id,
			"mods/install",
		])
			expect(() => validateMutation({ key, value: null })).toThrow()
		for (const id of ["../tmp", "private-1234", "..", "/tmp/directory"])
			expect(() =>
				validate([
					{
						_tag: "Profile",
						id: ProfileId.make(id),
						name: "Profile",
						icon: { _tag: "Glyph", name: "home" },
					},
				]),
			).toThrow()
	})
})

describe("encrypted folder", () => {
	it("retries a failed upload from the encrypted journal and converges after independent edits", async () => {
		const { a, b, parent, vault, host } = fixture()
		const first = await connect(a, host, parent, password, true)
		const original = pin("https://shared.example/")
		const base = [original]
		await first.commit({ entries: (await project(first, base)).entries, applied: base })
		const other = await connect(b, host, parent, password, false)
		await other.commit({ entries: (await project(other, base)).entries, applied: base })
		const left = await resume(a, host)
		const right = await resume(b, host)
		const localA = [original, pin("https://one.example/")]
		const localB = [original, pin("https://two.example/")]
		const saved = await project(left, localA)
		// Make only this device's destination unwritable after the folder read.
		const target = join(vault, first.device + ".bark")
		rmSync(target)
		mkdirSync(target)
		await expect(left.commit({ entries: saved.entries, applied: localA })).rejects.toThrow()
		rmSync(target, { recursive: true })
		await right.commit({ entries: (await project(right, localB)).entries, applied: localB })
		const retry = await resume(a, host)
		expect(retry.previous?.entries).toEqual(saved.entries)
		const merged = await project(retry, localA)
		expect(merged.entries).toHaveLength(3)
		await retry.commit({ entries: merged.entries, applied: [...localA, ...localB.slice(1)] })
		expect((await project(await resume(b, host), localB)).entries).toEqual(merged.entries)
	})

	it("rejects an incorrect passphrase, unsafe storage and altered files without overwriting anything", async () => {
		const { a, b, parent, vault, host } = fixture()
		await expect(connect(a, host, a, password, true)).rejects.toThrow()
		await expect(
			connect(
				a,
				{
					...host,
					protect: async () => {
						throw new Error("locked")
					},
				},
				parent,
				password,
				true,
			),
		).rejects.toThrow()
		expect(readdirSync(parent)).toEqual([])
		const session = await connect(a, host, parent, password, true)
		const applied = [pin("https://sensitive.example/")]
		await session.commit({ entries: (await project(session, applied)).entries, applied })
		const file = join(vault, session.device + ".bark")
		const original = readFileSync(file)
		for (const bytes of [original, readFileSync(join(a, "sync-v1"))]) {
			expect(bytes.includes("sensitive.example")).toBe(false)
			expect(bytes.includes(password)).toBe(false)
		}
		await expect(connect(b, host, parent, "incorrect passphrase", false)).rejects.toThrow()
		await expect(connect(b, host, parent, password, true)).rejects.toThrow()
		expect(await configured(b)).toBe(false)
		expect(readFileSync(file)).toEqual(original)
		const corrupted = Buffer.from(original)
		corrupted[14] = corrupted[14]! ^ 1
		writeFileSync(file, corrupted)
		await expect(resume(a, host)).rejects.toThrow()
		expect(readFileSync(file)).toEqual(corrupted)
	})
})

/** Exercise the real browser layer, replacing only the native dialog/key store and Settings message source. */
const runBrowser = (
	root: string,
	host: SyncPlatform,
	check: (
		browser: Browser["Service"],
		send: (request: SyncRequest, trusted?: boolean) => void,
	) => Effect.Effect<void>,
) => {
	const memory = memoryEngine()
	const messages = events<PageMessage>()
	let overlay: Page | undefined
	const runtime = developmentBrowser().pipe(
		Layer.updateService(UiHost, (ui) => ({
			...ui,
			loadUi: (view, query) => {
				if (query?.view === "overlay") overlay = view.page
				ui.loadUi(view, query)
			},
			messages: (channel) => (channel === Channel.sync ? messages.stream : ui.messages(channel)),
		})),
		Layer.provide(Layer.merge(portablePlatform(memory.transport, root), Layer.succeed(SyncHost, host))),
	)
	return Effect.gen(function* () {
		const browser = yield* Browser
		yield* Effect.sleep(5)
		while (browser.state().sync?.busy) yield* Effect.sleep(5)
		browser.runUserAction("ShowSettings", "Ui")
		expect(browser.state().overlay).toMatchObject({ _tag: "Settings" })
		yield* check(browser, (payload, trusted = true) => {
			if (!overlay) throw new Error("No overlay")
			messages.emit({ page: overlay, fromMainFrame: true, fromUiDocument: trusted, payload })
		})
	}).pipe(Effect.provide(runtime), Effect.timeout("5 seconds"), Effect.runPromise)
}
const synced = (browser: Browser["Service"]) =>
	Effect.gen(function* () {
		while (!browser.state().sync?.lastSync && !browser.state().sync?.problem) yield* Effect.sleep(5)
		expect(browser.state().sync?.problem).toBeNull()
	})

it("ignores a sync request after Settings closes and accepts one when it reopens", async () => {
	const { a, host } = fixture()
	const firstChoice = Deferred.makeUnsafe<boolean>()
	const choose = async (create: boolean) => {
		Deferred.doneUnsafe(firstChoice, Effect.succeed(create))
		return undefined
	}
	await runBrowser(a, { ...host, choose }, (browser, send) =>
		Effect.gen(function* () {
			browser.runUserAction("ShowSettings", "Ui")
			expect(browser.state().overlay).toBeNull()
			send({ _tag: "Create", passphrase: password })
			yield* Effect.yieldNow
			browser.runUserAction("ShowSettings", "Ui")
			send({ _tag: "Join", passphrase: password })
			expect(yield* Deferred.await(firstChoice)).toBe(false)
		}),
	)
})

it("reports a failed join, clears busy and accepts a subsequent setup", async () => {
	const { a, host, vault } = fixture()
	await runBrowser(a, host, (browser, send) =>
		Effect.gen(function* () {
			send({ _tag: "Join", passphrase: password })
			while (!browser.state().sync?.problem || browser.state().sync?.busy) yield* Effect.sleep(5)
			expect(browser.state().sync?.problem).toContain("Couldn’t join")
			expect(browser.state().sync?.connected).toBe(false)
			expect(existsSync(vault)).toBe(false)
			send({ _tag: "Create", passphrase: password })
			while (!browser.state().sync?.connected || browser.state().sync?.busy) yield* Effect.sleep(5)
			expect(browser.state().sync?.problem).toBeNull()
			expect(existsSync(vault)).toBe(true)
		}),
	)
})

it("sets up, joins, restores stable pins and keeps local-only data off the wire", async () => {
	const { a, b, host, vault } = fixture()
	const url = "https://work.example/"
	const theme = {
		...DEFAULT_THEME,
		id: ThemeId.make("custom-sample"),
		name: "Warm",
		origin: "Custom" as const,
	}
	writeFileSync(join(a, "themes.json"), savedThemes.write({ themes: [theme], themeId: theme.id }))
	writeFileSync(
		join(a, "sidebar.json"),
		savedTabs.write([
			{ kind: "Folder", id: "parent", name: "Work", collapsed: false },
			{ kind: "Folder", folder: "parent", id: "inner", name: "Read", collapsed: true },
			{
				zone: "Pinned",
				url,
				folder: "inner",
				name: "Notes",
				favicon: "secret-icon",
				history: { entries: [{ url: "https://history.example/", title: "Hidden" }], index: 0 },
			},
			{ zone: "Pinned", url: "https://user:password@credentials.example/" },
			{ zone: "Today", url: "https://today.example/", active: true },
		]),
	)
	writeFileSync(
		join(a, "layout.json"),
		savedLayout.write({
			...savedLayout.read(undefined),
			confirmQuit: false,
			searchEngine: { _tag: "Custom", template: "https://secret.example/?q=%s" },
		}),
	)
	await runBrowser(a, host, (browser, send) =>
		Effect.gen(function* () {
			expect(browser.state().sync?.connected).toBe(false)
			send({ _tag: "Create", passphrase: password }, false)
			yield* Effect.sleep(10)
			expect(existsSync(vault)).toBe(false)
			browser.runUserAction("NewPrivateProfile", "Ui")
			while (!browser.privateOnScreen()) yield* Effect.sleep(1)
			browser.openTab("https://private.example/", true, "Pinned")
			const encoded = yield* Schema.encodeEffect(BrowserState)(browser.state()).pipe(Effect.orDie)
			expect(encoded.sync).toBeUndefined()
			browser.selectProfileAt(0)
			browser.runUserAction("ShowSettings", "Ui")
			send({ _tag: "Create", passphrase: password })
			yield* synced(browser)
		}),
	)
	const first = await resume(a, host)
	const data = JSON.stringify((await project(testReplica(null, first.remote))).changes)
	expect(data).toContain(url)
	expect(data).not.toMatch(/secret|history|private|credentials|today|cookie|permission|agent|mods/i)
	writeFileSync(
		join(b, "sidebar.json"),
		savedTabs.write([{ zone: "Pinned", url: "https://local.example/", active: true }]),
	)
	await runBrowser(b, host, (browser, send) =>
		Effect.gen(function* () {
			send({ _tag: "Join", passphrase: password })
			yield* synced(browser)
			const state = browser.state()
			expect(state.tabs.map((tab) => tab.url).sort()).toEqual(["https://local.example/", url])
			expect(state.tabs.find((tab) => tab.url === url)).toMatchObject({
				folder: "inner",
				name: "Notes",
				asleep: true,
			})
			expect(state.folders.find((folder) => folder.id === "inner")).toMatchObject({
				parent: "parent",
				collapsed: true,
			})
			expect(state.themeId).toBe(theme.id)
			expect(state.confirmQuit).toBe(false)
			expect(state.searchEngine).toEqual({ _tag: "Google" })
		}),
	)
	await runBrowser(a, host, (browser, send) =>
		Effect.gen(function* () {
			yield* synced(browser)
			expect(browser.state().tabs.filter((tab) => tab.url === url)).toHaveLength(1)
			expect(browser.state().tabs.map((tab) => tab.url)).toContain("https://local.example/")
			send({ _tag: "Disconnect" })
			while (browser.state().sync?.connected) yield* Effect.sleep(5)
			expect(browser.state().tabs.map((tab) => tab.url)).toContain(url)
		}),
	)
	expect(await configured(a)).toBe(false)
	const joined = await resume(b, host)
	expect(
		(await project(testReplica(null, joined.remote))).changes.filter(
			(entry) => entry.value?._tag === "Pin",
		),
	).toHaveLength(2)
}, 15000)

it("syncs a pinned tab as its pinned page, and keeps it pinned wherever it has gone since", async () => {
	const { a, host } = fixture()
	const pin = "https://mail.example/"
	const away = "https://mail.example/message/1"
	writeFileSync(
		join(a, "sidebar.json"),
		savedTabs.write([{ zone: "Pinned", url: away, pin: { url: pin, title: "Mail", favicon: null } }]),
	)
	await runBrowser(a, host, (browser, send) =>
		Effect.gen(function* () {
			send({ _tag: "Create", passphrase: password })
			yield* synced(browser)
		}),
	)
	const data = JSON.stringify((await project(testReplica(null, (await resume(a, host)).remote))).changes)
	expect(data).toContain(pin)
	expect(data).not.toContain("message/1")
	await runBrowser(a, host, (browser) =>
		Effect.gen(function* () {
			yield* synced(browser)
			const { tabs } = browser.state()
			expect(tabs).toHaveLength(1)
			expect(tabs[0]).toMatchObject({ zone: "Pinned", url: away, pin: { url: pin }, away: true })
		}),
	)
}, 15000)

it("recovers a missing sidebar, keeps remote unpins open and detaches retired profiles", async () => {
	const { a, b, host } = fixture()
	const work = ProfileId.make("ab1234cd")
	const url = "https://meet.example/"
	writeFileSync(
		join(a, "profiles.json"),
		JSON.stringify({
			active: "default",
			profiles: [
				{ id: "default", name: "Home", themeId: "sky", icon: { _tag: "Glyph", name: "home" } },
				{ id: work, name: "Office", themeId: "dusk", icon: { _tag: "Glyph", name: "briefcase" } },
			],
		}),
	)
	writeFileSync(join(a, "sidebar.json"), savedTabs.write([{ zone: "Pinned", url }]))
	await runBrowser(a, host, (browser, send) =>
		Effect.gen(function* () {
			send({ _tag: "Create", passphrase: password })
			yield* synced(browser)
		}),
	)
	await runBrowser(b, host, (browser, send) =>
		Effect.gen(function* () {
			send({ _tag: "Join", passphrase: password })
			yield* synced(browser)
			expect(browser.state().profiles.find((owner) => owner.id === work)).toMatchObject({
				name: "Office",
				themeId: "dusk",
				private: false,
				pinnedCollapsed: false,
			})
			expect(browser.state().tabs.find((tab) => tab.url === url)?.zone).toBe("Pinned")
		}),
	)
	const previous = await resume(b, host)
	rmSync(join(b, "sidebar.json"))
	await runBrowser(b, host, (browser) =>
		Effect.gen(function* () {
			yield* synced(browser)
			expect(browser.state().tabs.find((tab) => tab.url === url)?.zone).toBe("Pinned")
		}),
	)
	expect((await resume(b, host)).remote).toEqual(previous.remote)
	const session = await resume(a, host)
	const applied = session.previous!.applied.filter(
		(item) => item._tag !== "Pin" && item._tag !== "Position" && !("id" in item && item.id === work),
	)
	await session.commit({
		entries: (await project(session, applied)).entries,
		applied,
	})
	await runBrowser(b, host, (browser) =>
		Effect.gen(function* () {
			yield* synced(browser)
			expect(browser.state().tabs.find((tab) => tab.url === url)?.zone).toBe("Today")
			expect(browser.state().profiles.find((owner) => owner.id === work)?.name).toBe("Office")
		}),
	)
	const merged = await resume(b, host)
	expect(
		(await project(testReplica(null, merged.remote))).changes.find(
			(change) => change.key === "profile/" + work,
		)?.value,
	).toBeNull()
}, 15000)
