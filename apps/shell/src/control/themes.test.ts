import { DEFAULT_THEME_ID, ShellCommand, ThemeId, type ThemeLook } from "@bark/protocol"
import { Effect, Option } from "effect"
import { expect, it } from "vitest"
import { withAgent } from "./test-agent.ts"

const shader = "fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f { return p; }"
const looks = (look: ThemeLook) => (look._tag === "Adaptive" ? [look.light, look.dark] : [look.backdrop])

it("makes a theme with a shader, shows it, and lets the agent change and delete its own unasked", () =>
	withAgent((agent, browser, asked) =>
		Effect.gen(function* () {
			const made = yield* agent("theme_save", {
				name: " Tide ",
				colors: ["#cfe8f5", "#9fc4ff"],
				shader,
			})
			expect(made).toMatchObject({ name: "Tide", origin: "Custom" })
			// Auto, with a dark version made from the light one, drawn by the same shader.
			expect(looks(made.look)).toMatchObject([
				{ scheme: "Light", texture: "Custom", shader, colors: ["#cfe8f5", "#9fc4ff"] },
				{ scheme: "Dark", texture: "Custom", shader },
			])
			expect(browser.state().themeId).toBe(made.id)

			const grainy = yield* agent("theme_save", { id: made.id, grain: 0.9, texture: "Silk" })
			expect(grainy.id).toBe(made.id)
			expect(looks(grainy.look)).toMatchObject([
				{ grain: 0.9, texture: "Silk", colors: ["#cfe8f5", "#9fc4ff"] },
				{ grain: 0.9 },
			])

			yield* agent("theme_select", { id: DEFAULT_THEME_ID })
			const listed = yield* agent("theme_list", {})
			expect(listed.wearing).toBe(DEFAULT_THEME_ID)
			expect(listed.themes.map((each) => each.id)).toContain(made.id)
			yield* agent("theme_delete", { id: made.id })
			expect(browser.state().themes.map((each) => each.id)).not.toContain(made.id)
			expect(asked).toEqual([])
		}),
	))

it("asks before an agent changes or deletes a theme of the user's, and leaves it when told no", () =>
	withAgent((agent, browser, asked) =>
		Effect.gen(function* () {
			const id = ThemeId.make("mine")
			const backdrop = { colors: ["#f2a0c0"], intensity: 1, grain: 0.2, scheme: "Light" } as const
			const mine = { id, name: "Mine", origin: "Custom", look: { _tag: "Fixed", backdrop } } as const
			browser.saveTheme(mine, true)
			const denied = [
				yield* Effect.flip(agent("theme_save", { id, grain: 1 })),
				yield* Effect.flip(agent("theme_delete", { id })),
			]
			expect(denied).toMatchObject([{ reason: "Denied" }, { reason: "Denied" }])
			expect(asked).toEqual([
				"Let an agent change your theme “Mine”?",
				"Let an agent delete your theme “Mine”?",
			])
			expect(browser.state().themes.find((each) => each.id === id)).toEqual(mine)
		}),
	))

it("asks about a theme of its own once the user has changed it, and does as it is allowed", () =>
	withAgent(
		(agent, browser, asked) =>
			Effect.gen(function* () {
				const { id } = yield* agent("theme_save", { name: "Tide", colors: ["#cfe8f5"], shader })
				const [backdrop] = looks(browser.state().themes.find((each) => each.id === id)!.look)
				browser.run(ShellCommand.cases.EditTheme.make({ backdrop: { ...backdrop!, grain: 0.7 } }))
				const saved = yield* agent("theme_save", { id, texture: "Halo" })
				expect(asked).toEqual(["Let an agent change your theme “Tide”?"])
				// What the user changed stays, and the theme stays theirs.
				expect(looks(saved.look)[0]).toMatchObject({ grain: 0.7, texture: "Halo" })
				yield* agent("theme_delete", { id })
				expect(asked).toHaveLength(2)
				expect(browser.state().themes.map((each) => each.id)).not.toContain(id)
			}),
		{ answer: 1 },
	))

it("refuses a shader that is wrong, a preset, a theme that is not there and one with nothing to go on", () =>
	withAgent((agent, browser, asked) =>
		Effect.gen(function* () {
			const before = browser.state().themes
			const refused = yield* Effect.forEach(
				[
					{ name: "Broken", colors: ["#cfe8f5"], shader: "fn shad() {}" },
					{ id: DEFAULT_THEME_ID, grain: 1 },
					{ id: ThemeId.make("gone"), grain: 1 },
					{ name: "Bare" },
					{ colors: ["#cfe8f5"] },
				] as const,
				(design) => Effect.flip(agent("theme_save", design)),
			)
			expect(refused.every((error) => "reason" in error && error.reason === "Invalid")).toBe(true)
			expect(refused.map((error) => error.message)).toEqual([
				"The shader: write `fn shade(p: vec2f, t: f32, aspect: f32) -> vec2f`",
				expect.stringContaining("never changes: leave id out"),
				"No theme gone: theme_list names them",
				"A new theme needs colors",
				"A new theme needs a name",
			])
			expect(yield* Effect.flip(agent("theme_delete", { id: DEFAULT_THEME_ID }))).toMatchObject({
				reason: "Invalid",
			})
			expect(browser.state().themes).toEqual(before)
			expect(asked).toEqual([])
		}),
	))

it("pictures a design in light and dark without keeping it", () => {
	const drawn: Array<string> = []
	return withAgent(
		(agent, browser) =>
			Effect.gen(function* () {
				const before = browser.state().themes
				const pictures = yield* agent("theme_preview", { colors: ["#cfe8f5"], texture: "Aurora" })
				expect(pictures.map((each) => [each.scheme, [...each.image]])).toEqual([
					["Light", [1]],
					["Dark", [2]],
				])
				expect(yield* agent("theme_preview", { id: DEFAULT_THEME_ID, mode: "Dark" })).toHaveLength(1)
				expect(drawn.slice(0, 2)).toEqual(["Light Aurora", "Dark Aurora"])
				expect(browser.state().themes).toEqual(before)
			}),
		{
			texture: ({ scheme, texture }) => {
				drawn.push(`${scheme} ${texture}`)
				return Effect.succeed({
					problem: null,
					picture: Option.some(Uint8Array.of(scheme === "Light" ? 1 : 2)),
				})
			},
		},
	)
})
