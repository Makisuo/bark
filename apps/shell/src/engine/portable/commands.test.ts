/**
 * The command contract between the shell and its native sides. One command of every kind the shell sends an
 * engine's pages, and one request of every kind it asks of them, goes down a native line as the shell sends
 * it (`nativeLine` with Chromium's adapter, encoded through `transport.ts`'s schemas), and the lines written
 * are `native/chromium/tests/commands.ndjson`, which `bark-chromium` decodes in its own tests
 * (`command.rs`): a field renamed on either side fails one of them.
 *
 * On a Mac the desktop's own reading of a line (`native/macos/Commands.swift`) is compiled and run over the
 * same file: it reads every one, and refuses one with no op, no integer id, or a serial that is no integer.
 *
 * `BARK_WRITE_FIXTURES=1 bun run test:once commands` writes the file again after a change to a command.
 */
import { Effect, Schema } from "effect"
import { constVoid } from "effect/Function"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { chromium } from "../chromium/engine.ts"
import { nativeLine } from "./native.ts"
import { PageCommand, Request } from "./transport.ts"

const NATIVE = join(import.meta.dirname, "../../../native")
const FIXTURE = join(NATIVE, "chromium/tests/commands.ndjson")

type Sent = typeof PageCommand.Type
type Asked = Request
/** The members of `U` whose `op` may be `K`, with it narrowed to `K`. */
type Of<U extends { readonly op: string }, K extends string> = U extends unknown
	? K extends U["op"]
		? Omit<U, "op"> & { readonly op: K }
		: never
	: never
/** What `native.ts` never lets onto an engine's line: a UI's document's own state. */
type Private = "message"

/** One example of each `op` of the schema, at least: the compiler asks for each. */
type Commands = { readonly [K in Exclude<Sent["op"], Private>]: ReadonlyArray<Of<Sent, K>> }
const commands = {
	create: [
		{ op: "create", id: 1, profile: "default", store: "store" },
		{ op: "create", id: 2, profile: "private", store: null, extensionTab: true },
		{
			op: "create",
			id: 3,
			profile: "default",
			store: "store",
			extensionPopup: { extension: "abc", page: 1 },
			script: "popupScript()",
			popup: true,
		},
	],
	bounds: [{ op: "bounds", id: 1, rect: { x: 0, y: 10, width: 800, height: 600.5 } }],
	visible: [{ op: "visible", id: 1, value: true }],
	mute: [{ op: "mute", id: 1, value: false }],
	autoDark: [{ op: "autoDark", id: 1, value: true }],
	mayFreeze: [{ op: "mayFreeze", id: 1, value: true }],
	radius: [{ op: "radius", id: 1, value: 8 }],
	zoom: [{ op: "zoom", id: 1, value: 1.25 }],
	background: [{ op: "background", id: 1, value: "#ffffff" }],
	navigate: [
		{ op: "navigate", id: 1, url: "https://example.com/" },
		{ op: "navigate", id: 1, url: "https://example.com/back", offset: -1, state: "entry" },
	],
	reload: [
		{ op: "reload", id: 1 },
		{ op: "reload", id: 1, fromOrigin: true },
	],
	stop: [{ op: "stop", id: 1 }],
	focus: [{ op: "focus", id: 1 }],
	print: [{ op: "print", id: 1 }],
	devtools: [
		{ op: "devtools", id: 1 },
		{ op: "devtools", id: 1, inspect: { x: 32, y: 48 } },
	],
	dispose: [
		{ op: "dispose", id: 1 },
		{ op: "dispose", id: 2, unload: true },
	],
	tryClose: [{ op: "tryClose", id: 1 }],
	hang: [{ op: "hang", id: 1, kill: false }],
	leave: [{ op: "leave", id: 1, serial: 4, value: true }],
	dragFile: [{ op: "dragFile", id: 1, value: "/tmp/file.txt" }],
	find: [{ op: "find", id: 1, text: "bark", backwards: false, request: 3 }],
	stopFind: [{ op: "stopFind", id: 1, clear: true }],
	agent: [{ op: "agent", id: 1, action: "watch", value: false }],
	popup: [{ op: "popup", id: 1, url: "https://example.com/window" }],
	mediaAction: [{ op: "mediaAction", id: 1, value: "pause" }],
	mediaSeek: [{ op: "mediaSeek", id: 1, value: 12.5 }],
	extensionTab: [
		{
			op: "extensionTab",
			id: 0,
			profile: "default",
			store: "store",
			action: "select",
			page: 1,
			window: 9,
		},
	],
	retire: [{ op: "retire", id: 0, profile: "private" }],
	notificationSites: [
		{
			op: "notificationSites",
			id: 0,
			profile: "default",
			allowed: ["https://chat.example"],
			blocked: ["https://news.example"],
		},
	],
	pageMenu: [
		{
			op: "pageMenu",
			id: 0,
			profile: "default",
			label: "Mods",
			items: [{ key: 1, label: "Save link", context: "link" }],
		},
	],
	credentials: [
		{ op: "credentials", id: 1, serial: 5, username: "bark", password: "secret" },
		{ op: "credentials", id: 1, serial: 6 },
	],
	trust: [{ op: "trust", id: 1, serial: 7, value: false }],
	clientCertificate: [
		{ op: "clientCertificate", id: 1, serial: 7, index: 0 },
		{ op: "clientCertificate", id: 1, serial: 8 },
	],
	external: [{ op: "external", id: 1, serial: 8, value: true }],
	permission: [{ op: "permission", id: 1, serial: 9, value: true }],
	navigating: [{ op: "navigating", id: 1, serial: 10 }],
	download: [
		{ op: "download", id: 0, profile: "default", store: "store", url: "https://example.com/a.zip" },
	],
	downloadTo: [{ op: "downloadTo", id: 0, download: 11, path: "/tmp/a.zip" }],
	downloadPause: [{ op: "downloadPause", id: 0, download: 11 }],
	downloadResume: [{ op: "downloadResume", id: 0, download: 11 }],
	downloadCancel: [{ op: "downloadCancel", id: 0, download: 11 }],
	blocking: [
		{
			op: "blocking",
			id: 0,
			blocked: ["ads.example"],
			filters: "@@||fine.ads.example^\n@@||ads.example^$domain=news.example",
			documents: ["exempt.example"],
			paused: { default: ["paused.example"] },
			pageScript: "pageScript()",
			isolatedScript: "isolatedScript()",
		},
	],
	blockingPaused: [{ op: "blockingPaused", id: 0, paused: { default: ["paused.example"], private: [] } }],
} as const satisfies Commands

/** Every request an engine is asked, as `commands` has every command. */
type Requests = { readonly [K in Asked["op"]]: ReadonlyArray<Of<Asked, K>> }
const requests = {
	script: [
		{ op: "script", id: 1, code: "document.title" },
		{ op: "script", id: 1, code: "go()", world: 2, gesture: true, awaitPromise: true, frames: false },
	],
	clear: [
		{ op: "clear", id: 0, profile: "default", store: "store", cache: false },
		{ op: "clear", id: 0, profile: "default", store: null, origin: "https://example.com", cache: true },
	],
	cookies: [{ op: "cookies", id: 0, profile: "default", store: "store" }],
	setCookies: [
		{
			op: "setCookies",
			id: 0,
			profile: "default",
			store: "store",
			cookies: [
				{
					url: "https://example.com/",
					name: "session",
					value: "1",
					domain: ".example.com",
					path: "/",
					secure: true,
					httpOnly: true,
					expirationDate: 1_900_000_000,
					sameSite: "lax",
				},
			],
		},
	],
	capture: [
		{ op: "capture", id: 1 },
		{ op: "capture", id: 1, maxWidth: 320 },
	],
	captureTop: [{ op: "captureTop", id: 1, height: 40 }],
	extensions: [
		{
			op: "extensions",
			id: 0,
			profile: "default",
			store: "store",
			action: "reconcile",
			packages: [{ id: "abc", version: "1.0", path: "/extensions/abc" }],
			removed: "def",
		},
		{ op: "extensions", id: 0, profile: "default", store: "store", action: "list" },
		{ op: "extensions", id: 0, profile: "default", store: null, action: "load", path: "/unpacked" },
		{ op: "extensions", id: 0, profile: "default", store: "store", action: "remove", extension: "abc" },
		{
			op: "extensions",
			id: 0,
			profile: "default",
			store: "store",
			action: "enable",
			extension: "abc",
			enabled: false,
		},
		{
			op: "extensions",
			id: 0,
			profile: "default",
			store: "store",
			action: "run",
			extension: "abc",
			page: 1,
		},
		{
			op: "extensions",
			id: 0,
			profile: "default",
			store: "store",
			action: "state",
			extension: "abc",
			page: 1,
		},
	],
	agent: [
		{ op: "agent", id: 1, action: "watch", value: true },
		{ op: "agent", id: 1, action: "protocol", method: "Page.navigate", params: '{"url":"about:blank"}' },
		{
			op: "agent",
			id: 1,
			action: "protocol",
			method: "Runtime.evaluate",
			params: "{}",
			session: "frame",
		},
	],
} as const satisfies Requests

/** A script an adapter adds (Chromium's media player's, say) is its own to change: the line keeps its place. */
const scripts = new Set(["mediaScript", "isolatedScript"])
const normalized = (line: string) =>
	JSON.stringify(JSON.parse(line), (key, value: unknown) =>
		scripts.has(key) && typeof value === "string" ? "<script>" : value,
	)

/** What goes down Chromium's line for every command and request above, in order. */
const written = async () => {
	const lines: string[] = []
	const line = nativeLine((text) => lines.push(text), constVoid)
	const { transport } = line.pages(chromium, "/bark")
	for (const each of Object.values(commands).flat()) transport.send(each)
	for (const each of Object.values(requests).flat()) Effect.runFork(transport.request(each))
	// The requests are written as their fibers start.
	await new Promise((resolve) => setTimeout(resolve, 0))
	line.quit()
	return lines.map(normalized)
}

it("writes every command and request down the line as the native sides decode them", async () => {
	const lines = await written()
	expect(lines).toHaveLength(Object.values(commands).flat().length + Object.values(requests).flat().length)
	for (const each of lines)
		expect(JSON.parse(each)).toMatchObject({ engine: "chromium", root: "/bark/Chromium" })
	const text = lines.join("\n") + "\n"
	if (process.env.BARK_WRITE_FIXTURES === "1") writeFileSync(FIXTURE, text)
	expect(existsSync(FIXTURE), "BARK_WRITE_FIXTURES=1 writes the contract").toBe(true)
	expect(text).toBe(readFileSync(FIXTURE, "utf8"))
})

it("sends no command the schema refuses", () => {
	const lines: string[] = []
	const line = nativeLine((text) => lines.push(text), constVoid)
	const { transport } = line.pages(chromium, "/bark")
	const errors: unknown[] = []
	const error = console.error
	console.error = (...said: unknown[]) => errors.push(said)
	try {
		// SAFETY: a command the compiler would refuse, as a caller that lost its types would send it.
		transport.send({ op: "navigate", id: 1 } as unknown as Sent)
	} finally {
		console.error = error
	}
	expect(lines).toEqual([])
	expect(errors).toHaveLength(1)
})

describe.runIf(process.platform === "darwin")("the desktop's reading of a command line", () => {
	/** What `CommandCheck` made of a line: what it read, or why it refused it. */
	const Checked = Schema.fromJsonString(
		Schema.Union([
			Schema.Struct({
				op: Schema.String,
				id: Schema.Finite,
				serial: Schema.NullOr(Schema.Finite),
				engine: Schema.NullOr(Schema.String),
			}),
			Schema.Struct({ refused: Schema.String }),
		]),
	)
	/** A line of the fixture, as far as the desktop reads it. */
	const Line = Schema.fromJsonString(
		Schema.Struct({
			op: Schema.String,
			id: Schema.Finite,
			serial: Schema.optional(Schema.Finite),
			engine: Schema.String,
		}),
	)
	const check = (input: string) => {
		const dir = mkdtempSync(join(tmpdir(), "bark-commands-"))
		try {
			const program = join(dir, "check")
			const built = spawnSync(
				"swiftc",
				[
					"-parse-as-library",
					join(NATIVE, "macos/Commands.swift"),
					join(NATIVE, "macos/tests/CommandCheck.swift"),
					"-o",
					program,
				],
				{ encoding: "utf8" },
			)
			expect(built.status, built.stderr).toBe(0)
			const ran = spawnSync(program, { input, encoding: "utf8" })
			expect(ran.status, ran.stderr).toBe(0)
			return ran.stdout
				.trim()
				.split("\n")
				.map((line) => Schema.decodeSync(Checked)(line))
		} finally {
			rmSync(dir, { recursive: true, force: true })
		}
	}

	it("reads every command and request the shell sends, and refuses a line it cannot", () => {
		const fixture = readFileSync(FIXTURE, "utf8").trim().split("\n")
		const wrong = [
			"not json",
			"[1]",
			'{"id":1}',
			'{"op":"navigate","id":"1"}',
			'{"op":"navigate","id":true}',
			'{"op":"script","id":1,"serial":1.5}',
			'{"op":"navigate","id":1,"engine":7}',
		]
		const read = check([...fixture, ...wrong].join("\n") + "\n")
		expect(read).toHaveLength(fixture.length + wrong.length)
		fixture.forEach((line, index) => {
			const sent = Schema.decodeSync(Line)(line)
			expect(read[index]).toEqual({
				op: sent.op,
				id: sent.id,
				serial: sent.serial ?? null,
				engine: sent.engine,
			})
		})
		expect(read.slice(fixture.length)).toEqual([
			{ refused: "The native host could not read the shell's unnamed command: it is not JSON" },
			{ refused: "The native host could not read the shell's unnamed command: it is not an object" },
			{
				refused:
					"The native host could not read the shell's unnamed command: `op` is missing or not a string",
			},
			{
				refused:
					"The native host could not read the shell's navigate command: `id` is missing or not an integer",
			},
			{
				refused:
					"The native host could not read the shell's navigate command: `id` is missing or not an integer",
			},
			{
				refused:
					"The native host could not read the shell's script command: `serial` is not an integer",
			},
			{
				refused:
					"The native host could not read the shell's navigate command: `engine` is not a string",
			},
		])
	}, 120_000)
})
