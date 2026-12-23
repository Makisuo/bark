import { capsuleMaterial } from "@bark/ui/rune/BarkDesign"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { encodeChromeCommand, encodeHostCommand } from "./HostCommands.ts"

it("encodes valid Rune host and chrome commands to JSON", () => {
	expect(JSON.parse(encodeHostCommand({ op: "scheme", id: 1, dark: true })!)).toEqual({
		op: "scheme",
		id: 1,
		dark: true,
	})
	expect(
		JSON.parse(
			encodeHostCommand({
				op: "linkPreview",
				id: 1,
				lead: "Open ",
				emphasis: "https://example.com",
				trail: " in Peek",
				fill: "#121212",
				x: 10,
				y: 20,
				width: 300,
				height: 200,
			})!,
		),
	).toMatchObject({ op: "linkPreview", id: 1, emphasis: "https://example.com" })
	expect(JSON.parse(encodeChromeCommand({ op: "show", id: 2 })!)).toEqual({ op: "show", id: 2 })
})

it("rejects malformed host and chrome commands instead of writing them", () => {
	const errors: unknown[] = []
	const original = console.error
	console.error = (...args: unknown[]) => errors.push(args)
	try {
		expect(encodeHostCommand({ op: "scheme", id: 1.5, dark: true })).toBeUndefined()
		expect(encodeChromeCommand({ op: "show", id: Number.NaN })).toBeUndefined()
	} finally {
		console.error = original
	}
	expect(errors).toHaveLength(2)
})

it("carries Tessera’s glass capsules to AppKit and leaves dismissal commands plain", () => {
	const toast = { op: "toast", id: 1, overlay: 2 } as const
	const preview = { op: "linkPreview", id: 1 } as const
	for (const command of [
		{ ...toast, material: capsuleMaterial("bark.toastPill") },
		{ ...preview, material: capsuleMaterial("bark.linkCapsule") },
	]) {
		expect(JSON.parse(encodeHostCommand(command)!)).toMatchObject({ material: "glass" })
	}
	expect(JSON.parse(encodeHostCommand(toast)!)).toEqual(toast)
	expect(JSON.parse(encodeHostCommand(preview)!)).toEqual(preview)
})

const RUNE = join(import.meta.dirname, "../../../ui/native/rune")
const WEBKIT = join(import.meta.dirname, "../../native/webkit")
const MACOS = join(import.meta.dirname, "../../native/macos")

/** The module the renderer imports, `BarkHost`, as `build.sh` puts it together. */
const HOST = [
	"Host",
	"Inspector",
	"Commands",
	"Icons",
	"Dialogs",
	"Headless",
	"OwnApp",
	"Handoff",
	"Launcher",
	"PictureInPicture",
].map((file) => join(MACOS, `${file}.swift`))

/** Compiles `sources` with a check of theirs and runs it. `host` is for a source that imports `BarkHost`. */
const checkNative = (
	sources: string | ReadonlyArray<string>,
	check: string,
	native = RUNE,
	{ host = false } = {},
) => {
	const dir = mkdtempSync(join(tmpdir(), "bark-rune-"))
	try {
		const program = join(dir, "check")
		if (host)
			execFileSync("swiftc", [
				"-parse-as-library",
				"-emit-library",
				"-static",
				"-emit-module",
				"-module-name",
				"BarkHost",
				"-emit-module-path",
				join(dir, "BarkHost.swiftmodule"),
				"-o",
				join(dir, "libBarkHost.a"),
				...HOST,
			])
		execFileSync("swiftc", [
			"-parse-as-library",
			...(host ? ["-I", dir, "-L", dir, "-lBarkHost"] : []),
			...[sources].flat().map((source) => join(native, source)),
			join(native, "tests", check),
			"-o",
			program,
		])
		execFileSync(program)
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

it.runIf(process.platform === "darwin")(
	"resizes native glass and switches to accessible fills in place",
	() => checkNative("GlassPill.swift", "GlassPillCheck.swift"),
	30000,
)

it.runIf(process.platform === "darwin")(
	"keeps the pointer over a menu that has the keyboard from the rows under it, as the window hears each move",
	() => checkNative("Pointer.swift", "PointerCheck.swift"),
	30000,
)

it.runIf(process.platform === "darwin")(
	"tells a screen reader of the row under a point, and not of the box or the clear surface it is in",
	() =>
		checkNative(
			["Pointer.swift", "GlassPill.swift", "Frames.swift", "Toast.swift", "WindowTree.swift"],
			"WindowTreeCheck.swift",
			RUNE,
			{ host: true },
		),
	30000,
)

it.runIf(process.platform === "darwin")(
	"draws menus when the update window takes keys before its occlusion changes",
	() => checkNative("Frames.swift", "SurfaceCheck.swift"),
	30000,
)

it.runIf(process.platform === "darwin")(
	"compiles the downloaded blocking lists for the first WebKit page, which has the bundled one until then",
	() => checkNative("Blocking.swift", "BlockingCheck.swift", WEBKIT),
	30000,
)

it.runIf(process.platform === "darwin")(
	"draws the agent's orb once as a film that loops, and plays it cut to its list",
	() => checkNative("Orb.swift", "OrbCheck.swift"),
	30000,
)
